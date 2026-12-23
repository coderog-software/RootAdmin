package provider

import (
	"context"
	"errors"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/booldefault"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/int64planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/coderog-software/rootadmin/terraform-provider/internal/client"
)

type addonResource struct{ c *client.Client }

func newAddonResource() resource.Resource { return &addonResource{} }

type addonModel struct {
	ID                  types.String `tfsdk:"id"`
	Name                types.String `tfsdk:"name"`
	Kind                types.String `tfsdk:"kind"`
	ServerID            types.String `tfsdk:"server_id"`
	Version             types.String `tfsdk:"version"`
	MemoryMb            types.Int64  `tfsdk:"memory_mb"`
	CustomerID          types.String `tfsdk:"customer_id"`
	DeleteDataOnDestroy types.Bool   `tfsdk:"delete_data_on_destroy"`
	Slug                types.String `tfsdk:"slug"`
	Status              types.String `tfsdk:"status"`
	Host                types.String `tfsdk:"host"`
	Port                types.Int64  `tfsdk:"port"`
	Database            types.String `tfsdk:"database"`
	Username            types.String `tfsdk:"username"`
}

func (r *addonResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_addon"
}

func (r *addonResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	replace := []planmodifier.String{stringplanmodifier.RequiresReplace()}
	keep := []planmodifier.String{stringplanmodifier.UseStateForUnknown()}
	resp.Schema = schema.Schema{
		Description: "A database, cache or S3 storage add-on on a server's private network. " +
			"Passwords stay in the panel: link the add-on to a project to give it the connection variables.",
		Attributes: map[string]schema.Attribute{
			"id":        schema.StringAttribute{Computed: true, PlanModifiers: keep},
			"name":      schema.StringAttribute{Required: true, PlanModifiers: replace},
			"kind":      schema.StringAttribute{Required: true, PlanModifiers: replace, Description: "postgres, mysql, mariadb, redis, valkey or s3."},
			"server_id": schema.StringAttribute{Required: true, PlanModifiers: replace},
			"version": schema.StringAttribute{
				Optional: true, Computed: true,
				PlanModifiers: []planmodifier.String{stringplanmodifier.RequiresReplace(), stringplanmodifier.UseStateForUnknown()},
				Description:   "Major version; the panel's default when left out.",
			},
			"memory_mb": schema.Int64Attribute{
				Optional:      true,
				PlanModifiers: []planmodifier.Int64{int64planmodifier.RequiresReplace()},
			},
			"customer_id": schema.StringAttribute{Optional: true, PlanModifiers: replace},
			"delete_data_on_destroy": schema.BoolAttribute{
				Optional: true, Computed: true, Default: booldefault.StaticBool(false),
				Description: "Also delete the data volume on destroy. Off by default, so the data can be restored later.",
			},
			"slug":     schema.StringAttribute{Computed: true, PlanModifiers: keep},
			"status":   schema.StringAttribute{Computed: true},
			"host":     schema.StringAttribute{Computed: true, PlanModifiers: keep, Description: "Host name on the private network."},
			"port":     schema.Int64Attribute{Computed: true, PlanModifiers: []planmodifier.Int64{int64planmodifier.UseStateForUnknown()}},
			"database": schema.StringAttribute{Computed: true, PlanModifiers: keep},
			"username": schema.StringAttribute{Computed: true, PlanModifiers: keep},
		},
	}
}

func (r *addonResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

func (r *addonResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("id"), req, resp)
}

func (r *addonResource) fill(ctx context.Context, m *addonModel) (bool, error) {
	var a client.Addon
	if err := r.c.Get(ctx, "/addons/"+m.ID.ValueString(), &a); err != nil {
		if errors.Is(err, client.ErrNotFound) {
			return false, nil
		}
		return true, err
	}
	m.Name = keepIfSame(m.Name, &a.Name)
	m.Kind = types.StringValue(a.Kind)
	m.ServerID = types.StringValue(a.ServerID)
	m.Version = types.StringValue(a.Version)
	m.MemoryMb = optInt(a.MemoryMb)
	m.CustomerID = optString(a.CustomerID)
	m.Slug = types.StringValue(a.Slug)
	m.Status = types.StringValue(a.Status)
	m.Host = types.StringValue(a.Host)
	m.Port = types.Int64Value(a.Port)
	m.Database = optString(a.Database)
	m.Username = optString(a.Username)
	if m.DeleteDataOnDestroy.IsNull() || m.DeleteDataOnDestroy.IsUnknown() {
		m.DeleteDataOnDestroy = types.BoolValue(false)
	}
	return true, nil
}

func (r *addonResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan addonModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	in := map[string]any{
		"name":     plan.Name.ValueString(),
		"kind":     plan.Kind.ValueString(),
		"serverId": plan.ServerID.ValueString(),
	}
	if v := strPtr(plan.Version); v != nil {
		in["version"] = v
	}
	if v := strPtr(plan.CustomerID); v != nil {
		in["customerId"] = v
	}
	if !plan.MemoryMb.IsNull() && !plan.MemoryMb.IsUnknown() {
		in["memoryMb"] = plan.MemoryMb.ValueInt64()
	}
	var created struct {
		AddonID string `json:"addonId"`
	}
	if err := r.c.Run(ctx, "addon.create", in, &created); err != nil {
		resp.Diagnostics.AddError("Could not create add-on", err.Error())
		return
	}
	plan.ID = types.StringValue(created.AddonID)
	if _, err := r.fill(ctx, &plan); err != nil {
		resp.Diagnostics.AddError("Could not read add-on", err.Error())
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *addonResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state addonModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	found, err := r.fill(ctx, &state)
	if err != nil {
		resp.Diagnostics.AddError("Could not read add-on", err.Error())
		return
	}
	if !found {
		resp.State.RemoveResource(ctx)
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, state)...)
}

// Update only changes delete_data_on_destroy; everything else replaces.
func (r *addonResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan, state addonModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	state.DeleteDataOnDestroy = plan.DeleteDataOnDestroy
	if _, err := r.fill(ctx, &state); err != nil {
		resp.Diagnostics.AddError("Could not read add-on", err.Error())
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, state)...)
}

func (r *addonResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state addonModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	err := r.c.Run(ctx, "addon.delete", map[string]any{
		"addonId":    state.ID.ValueString(),
		"deleteData": state.DeleteDataOnDestroy.ValueBool(),
	}, nil)
	if err != nil {
		resp.Diagnostics.AddError("Could not delete add-on", err.Error())
	}
}
