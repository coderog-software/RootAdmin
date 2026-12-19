package provider

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/coderog-software/rootadmin/terraform-provider/internal/client"
)

type addonLinkResource struct{ c *client.Client }

func newAddonLinkResource() resource.Resource { return &addonLinkResource{} }

type addonLinkModel struct {
	ID        types.String `tfsdk:"id"`
	AddonID   types.String `tfsdk:"addon_id"`
	ProjectID types.String `tfsdk:"project_id"`
	Prefix    types.String `tfsdk:"prefix"`
}

func (r *addonLinkResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_addon_link"
}

func (r *addonLinkResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	replace := []planmodifier.String{stringplanmodifier.RequiresReplace()}
	resp.Schema = schema.Schema{
		Description: "Connects an add-on to a project: the project gets its connection variables (such as DATABASE_URL) from the next deploy.",
		Attributes: map[string]schema.Attribute{
			"id": schema.StringAttribute{
				Computed:      true,
				PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()},
			},
			"addon_id":   schema.StringAttribute{Required: true, PlanModifiers: replace},
			"project_id": schema.StringAttribute{Required: true, PlanModifiers: replace},
			"prefix": schema.StringAttribute{
				Optional: true, Computed: true,
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace(), stringplanmodifier.UseStateForUnknown()},
				Description:   "Optional prefix for the variables, e.g. CACHE gives CACHE_REDIS_URL.",
			},
		},
	}
}

func (r *addonLinkResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

// ImportState takes <project id>/<add-on id>.
func (r *addonLinkResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	parts := strings.Split(req.ID, "/")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		resp.Diagnostics.AddError("Bad import id", "Use <project id>/<add-on id>.")
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, addonLinkModel{
		ID: types.StringValue(req.ID), ProjectID: types.StringValue(parts[0]),
		AddonID: types.StringValue(parts[1]), Prefix: types.StringUnknown(),
	})...)
}

func (r *addonLinkResource) find(ctx context.Context, m *addonLinkModel) (*client.LinkEntry, error) {
	var p client.Project
	if err := r.c.Get(ctx, "/projects/"+m.ProjectID.ValueString(), &p); err != nil {
		if errors.Is(err, client.ErrNotFound) {
			return nil, nil
		}
		return nil, err
	}
	for i := range p.Addons {
		if p.Addons[i].AddonID == m.AddonID.ValueString() {
			return &p.Addons[i], nil
		}
	}
	return nil, nil
}

func (r *addonLinkResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan addonLinkModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	in := map[string]any{"addonId": plan.AddonID.ValueString(), "projectId": plan.ProjectID.ValueString()}
	if v := strPtr(plan.Prefix); v != nil && v != "" {
		in["prefix"] = v
	}
	if err := r.c.Run(ctx, "addon.link", in, nil); err != nil {
		resp.Diagnostics.AddError("Could not link add-on", err.Error())
		return
	}
	plan.ID = types.StringValue(fmt.Sprintf("%s/%s", plan.ProjectID.ValueString(), plan.AddonID.ValueString()))
	link, err := r.find(ctx, &plan)
	if err != nil || link == nil {
		resp.Diagnostics.AddError("Could not read link", fmt.Sprint("the link is missing after creating it: ", err))
		return
	}
	plan.Prefix = keepIfSame(plan.Prefix, &link.Prefix)
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *addonLinkResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state addonLinkModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	link, err := r.find(ctx, &state)
	if err != nil {
		resp.Diagnostics.AddError("Could not read link", err.Error())
		return
	}
	if link == nil {
		resp.State.RemoveResource(ctx)
		return
	}
	state.Prefix = keepIfSame(state.Prefix, &link.Prefix)
	resp.Diagnostics.Append(resp.State.Set(ctx, state)...)
}

func (r *addonLinkResource) Update(context.Context, resource.UpdateRequest, *resource.UpdateResponse) {
	// Every attribute forces a new link.
}

func (r *addonLinkResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state addonLinkModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.c.Run(ctx, "addon.unlink", map[string]any{
		"addonId": state.AddonID.ValueString(), "projectId": state.ProjectID.ValueString(),
	}, nil); err != nil {
		resp.Diagnostics.AddError("Could not unlink add-on", err.Error())
	}
}
